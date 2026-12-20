import { fail } from '../files.mjs';
import { estimateInput, outputBudget, prompt, stream, system, transport, withKey, wrongShape } from './stream.mjs';

export const id = 'claude';
export const name = 'Claude';
// USD per million input and output tokens, checked 19 Dec 2026.
const prices = {
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.10, 0.50],
  'claude-opus-5-5': [4, 20],
};
export const models = Object.keys(prices);

function quote(job) {
  const model = job.model ?? models[0];
  if (!models.includes(model)) fail('Choose a Claude model.');
  const input = estimateInput(job);
  if (model === 'claude-haiku-5-5' && input > 100000)
    fail('Haiku is priced for up to 100,000 input tokens. Send less or choose another model.');
  const [incoming, outgoing] = prices[model];
  return { model, input, price: (i, o) => (i * incoming + o * outgoing) / 1000000 };
}

export function estimate(job, usual = false) {
  const { input, price } = quote(job);
  return price(input, outputBudget(job, usual));
}

function consume(event, reply) {
  switch (event.type) {
    case 'message_start':
      reply.usage.input = event.message?.usage?.input_tokens;
      break;
    case 'content_block_delta':
      if (event.delta?.type !== 'text_delta' || typeof event.delta.text !== 'string') wrongShape();
      reply.delta = event.delta.text;
      break;
    case 'message_delta':
      reply.stop = event.delta?.stop_reason;
      reply.usage.output = event.usage?.output_tokens;
      break;
    case 'message_stop': return true;
    case 'ping': case 'content_block_start': case 'content_block_stop': break;
    default: wrongShape();
  }
}

export function createClaude(options = {}) {
  const request = transport('https://api.anthropic.com/v1', options);
  const run = (job, context) => withKey(context, () => {
    const { model, price } = quote(job);
    const headers = { 'x-api-key': context.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
    const body = { model, system, max_tokens: outputBudget(job), stream: true, messages: [{ role: 'user', content: prompt(job) }] };
    return request('/messages', headers, body, context.signal, (response, activity) => stream(response, job, context, consume, price, activity));
  });
  return { id, name, models, estimate, run };
}

export const { run } = createClaude();
