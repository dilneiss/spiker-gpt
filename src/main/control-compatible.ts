import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveChatModel } from '../shared/chat-models.js';
import { getChatModels } from './chat-models.js';
import { actionsAllowed } from './control-actions.js';
import { RequestError } from './control-reads.js';
import { redactSecretText } from './redaction.js';
import { deliveryProof, listInputs } from './session/input.js';
import { getSessionOrNullIfMissing, readCompletedFinal, readRecentEvents } from './session/store.js';

const MAX_TEXT = 64_000;
const REPLY_TIMEOUT_MS = 5 * 60_000;
const MAX_ACTIVE = 4;
const history = new Map<string, Message[]>();
let active = 0;

type Message = { role: string; content: string };
type Fields = Record<string, unknown>;

function bad(message: string): never {
  throw new RequestError(400, 'invalid_request', message);
}

function fields(value: unknown): Fields {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) bad('Expected an object.');
  return value as Fields;
}

function content(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) bad('Message content must be text.');
  return value.map((value) => {
    const part = fields(value);
    if (!['text', 'input_text', 'output_text'].includes(String(part.type)) || typeof part.text !== 'string') {
      bad('The local adapter supports text content only.');
    }
    return part.text;
  }).join('\n');
}

function messages(value: unknown, chatCompletions: boolean): Message[] {
  if (!Array.isArray(value) || value.length === 0) bad('Provide a nonempty message list.');
  return value.map((value) => {
    const item = fields(value);
    if (chatCompletions && item.role === 'tool') {
      if (typeof item.tool_call_id !== 'string' || !item.tool_call_id.trim()) bad('A tool history message needs a tool_call_id.');
      return { role: 'tool history', content: JSON.stringify({ id: item.tool_call_id, output: content(item.content) }) };
    }
    if (chatCompletions && item.role === 'assistant' && Array.isArray(item.tool_calls) && item.tool_calls.length) {
      const calls = item.tool_calls.map(value => {
        const call = fields(value);
        if (call.type !== 'function' || typeof call.id !== 'string' || !call.id.trim()) bad('Expected a historical function call with an ID.');
        const fn = fields(call.function);
        if (typeof fn.name !== 'string' || !fn.name.trim()) bad('A historical function call needs a name.');
        return { id: call.id, name: fn.name };
      });
      const text = item.content == null ? '' : content(item.content);
      return { role: 'assistant', content: [text, 'Previous tool calls: ' + JSON.stringify(calls)].filter(Boolean).join('\n') };
    }
    if (typeof item.role !== 'string' || !['user', 'assistant', 'developer', 'system'].includes(item.role) ||
        (item.type !== undefined && item.type !== 'message') || (item.tool_calls != null && (!Array.isArray(item.tool_calls) || item.tool_calls.length > 0))) {
      bad('The local adapter accepts text messages with user, assistant, developer, or system roles.');
    }
    return { role: item.role, content: content(item.content) };
  });
}

function selection(model: string, effort: unknown) {
  if (model === 'auto' || model === 'automatic') return {};
  const catalog = getChatModels();
  const choice = catalog.state === 'ready' ? resolveChatModel(catalog.models, model) : undefined;
  if (!choice) throw new RequestError(404, 'model_not_found', 'Use an exact model ID from GET /v1/models, or auto.');
  const level = effort ?? choice.efforts.find((value) => value === 'medium') ?? choice.efforts[0];
  if (!choice.efforts.some((value) => value === level)) bad('This reasoning effort is unavailable for the selected model.');
  return { model: choice.id, reasoningEffort: level };
}

function parseRequest(route: string, raw: unknown) {
  const body = fields(raw);
  const responses = route === '/v1/responses';
  if (typeof body.model !== 'string' || !body.model.trim()) bad('Provide a model ID.');
  const model = body.model.trim();
  if (body.stream !== undefined && typeof body.stream !== 'boolean') bad('stream must be a boolean.');
  if (body.background === true || body.conversation != null || (body.n != null && body.n !== 1)) {
    bad('This adapter supports one foreground text answer per request.');
  }
  const format = responses ? (body.text == null ? undefined : fields(body.text).format) : body.response_format;
  if (format != null && fields(format).type !== 'text') bad('Use text output in the local adapter.');
  // Some clients advertise optional tools even in chat. Text is a valid outcome with auto.
  if (body.tool_choice != null && body.tool_choice !== 'none' && body.tool_choice !== 'auto') {
    bad('Required tool calls are unavailable. Select chat mode in your client.');
  }

  const input: Message[] = responses && typeof body.input === 'string'
    ? [{ role: 'user', content: body.input }]
    : messages(responses ? body.input : body.messages, !responses);
  if (!input.some((message) => message.role === 'user' && message.content.trim())) bad('Provide a user message.');
  let previous: Message[] = [];
  if (responses && body.previous_response_id != null) {
    const found = typeof body.previous_response_id === 'string' ? history.get(body.previous_response_id) : undefined;
    if (!found) throw new RequestError(404, 'response_not_found', 'Send the conversation history again in input.');
    previous = found;
  }
  const conversation = [...previous, ...input];
  const context = responses && body.instructions != null
    ? [{ role: 'developer', content: content(body.instructions) }, ...conversation] : conversation;
  const prompt = context.length === 1 && context[0]?.role === 'user' ? context[0].content
    : context.map((message) => `[${message.role}]\n${message.content}`).join('\n\n');
  if (prompt.length > MAX_TEXT) bad('The combined conversation must fit in 64,000 characters.');
  const effort = responses && body.reasoning != null ? fields(body.reasoning).effort : body.reasoning_effort;
  const chosen = selection(model, effort);
  return { responses, stream: body.stream === true, model: chosen.model ?? 'auto', chosen, prompt, conversation, store: body.store !== false };
}

async function waitForText(id: string, signal: AbortSignal): Promise<string> {
  const until = performance.now() + REPLY_TIMEOUT_MS;
  while (performance.now() < until) {
    signal.throwIfAborted();
    if (!actionsAllowed()) throw new RequestError(403, 'actions_disabled', 'Local API actions were turned off.');
    const row = (await listInputs()).find((entry) => entry.id === id);
    if (row && ['failed', 'cancelled'].includes(row.state) && deliveryProof(row) === 'not_sent') {
      throw new RequestError(502, 'input_not_sent', 'SpikerGPT could not send the input. Check the new chat in SpikerGPT.');
    }
    const session = await getSessionOrNullIfMissing(id);
    if (session?.conversationId) {
      const answer = await readCompletedFinal(id, session.conversationId);
      if (answer) {
        if (!answer.text.trim()) throw new RequestError(502, 'no_text', 'ChatGPT completed the turn without text.');
        return redactSecretText(answer.text);
      }
      const [providerError] = await readRecentEvents(id, 1, { kinds: ['chat_error'] });
      if (providerError?.kind === 'chat_error' && providerError.blocking && providerError.retryAt && providerError.retryAt > Date.now()) {
        throw new RequestError(429, 'rate_limit_exceeded', 'ChatGPT paused this conversation until ' + new Date(providerError.retryAt).toISOString() + '.');
      }
    }
    await delay(1_000, undefined, { signal });
  }
  throw new RequestError(504, 'reply_timeout', 'SpikerGPT did not confirm a reply in time. Check its chat before sending again.');
}

export function compatibleError(error: RequestError) {
  const type = error.status === 429 ? 'rate_limit_error' : error.status < 500 ? 'invalid_request_error' : 'api_error';
  return { error: { message: error.detail ?? error.code, type, code: error.code, param: null } };
}

function data(res: ServerResponse, payload: unknown, event?: string): void {
  res.write((event ? `event: ${event}\n` : '') + `data: ${JSON.stringify(payload)}\n\n`);
}

function responseSse(res: ServerResponse) {
  let sequence = 0;
  return (type: string, payload: Fields): void => {
    data(res, { type, sequence_number: sequence++, ...payload }, type);
  };
}

export async function handleCompatible(
  res: ServerResponse,
  route: string,
  body: unknown,
  admit: (body: unknown) => Promise<void>,
  reply: (status: number, body: unknown) => void
): Promise<void> {
  if (active >= MAX_ACTIVE) throw new RequestError(429, 'busy', 'Too many local model requests in flight.');
  const request = parseRequest(route, body);
  const id = randomUUID();
  const signal = new AbortController();
  const close = () => signal.abort();
  res.once('close', close);
  active++;
  let heartbeat: NodeJS.Timeout | undefined;
  const created = Math.floor(Date.now() / 1000);
  const responseId = 'resp_' + id;
  const messageId = 'msg_' + id;
  const baseResponse = { id: responseId, object: 'response', model: request.model, created_at: created, error: null,
    incomplete_details: null, tools: [], tool_choice: 'none', parallel_tool_calls: false, usage: null };
  const event = responseSse(res);
  const chatBase = { id: 'chatcmpl-' + id, created, model: request.model };

  try {
    await admit({ id, text: request.prompt, ...request.chosen });
    if (signal.signal.aborted) return;
    if (request.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
      res.flushHeaders();
      heartbeat = setInterval(() => res.write(': waiting for SpikerGPT\n\n'), 10_000);
      if (request.responses) {
        const response = { ...baseResponse, status: 'in_progress', output: [] };
        event('response.created', { response });
        event('response.in_progress', { response });
      } else {
        data(res, { ...chatBase, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] });
      }
    }
    const text = await waitForText(id, signal.signal);
    if (signal.signal.aborted) return;
    if (!actionsAllowed()) throw new RequestError(403, 'actions_disabled', 'Local API actions were turned off.');
    if (!request.responses) {
      if (!request.stream) return reply(200, { ...chatBase, object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] });
      data(res, { ...chatBase, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] });
      data(res, { ...chatBase, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
      res.end('data: [DONE]\n\n');
      return;
    }

    if (request.store && request.prompt.length + text.length <= MAX_TEXT) {
      if (history.size >= 64) history.delete(history.keys().next().value!);
      history.set(responseId, [...request.conversation, { role: 'assistant', content: text }]);
    }
    const part = { type: 'output_text', annotations: [], logprobs: [], text };
    const item = { id: messageId, type: 'message', role: 'assistant', status: 'completed', content: [part] };
    const response = { ...baseResponse, status: 'completed', completed_at: Math.floor(Date.now() / 1000), output: [item] };
    if (!request.stream) return reply(200, response);
    const location = { item_id: messageId, output_index: 0, content_index: 0 };
    event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
    event('response.content_part.added', { ...location, part: { ...part, text: '' } });
    event('response.output_text.delta', { ...location, delta: text, logprobs: [] });
    event('response.output_text.done', { ...location, text, logprobs: [] });
    event('response.content_part.done', { ...location, part });
    event('response.output_item.done', { output_index: 0, item });
    event('response.completed', { response });
    res.end();
  } catch (error) {
    if (signal.signal.aborted) return;
    if (!res.headersSent) throw error;
    const failure = compatibleError(error instanceof RequestError ? error : new RequestError(500, 'internal_error')).error;
    if (request.responses) event('response.failed', { response: { ...baseResponse, status: 'failed', output: [],
      error: { code: failure.code, message: failure.message } } });
    else data(res, { error: failure });
    res.end();
  } finally {
    clearInterval(heartbeat);
    res.off('close', close);
    active--;
  }
}

export function clearCompatibleHistory(): void {
  history.clear();
}
