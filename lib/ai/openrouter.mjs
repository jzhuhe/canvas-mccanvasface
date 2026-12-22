import { fail } from '../files.mjs';
import { hide } from '../keys.mjs';
import { estimateInput, outputBudget, prompt, refused, stream, system, transport, withKey, wrongShape } from './stream.mjs';

export const id = 'openrouter';
export const name = 'OpenRouter';

function rate(value) {
  if (typeof value === 'string' && /^\d+(\.\d+)?([eE][+-]?\d+)?$/.test(value)) value = Number(value);
  return Number.isFinite(value) && value >= 0 ? value : NaN;
}

async function readPrices(response, demo) {
  let list;
  try { list = (await response.json()).data; } catch { wrongShape(); }
  if (!Array.isArray(list)) wrongShape();
  const prices = new Map();
  for (const model of list) {
    if (typeof model?.id !== 'string' || !model.id.trim() || hide(model.id) !== model.id) continue;
    const p = model.pricing;
    const input = rate(p?.prompt), output = rate(p?.completion);
    const fee = rate(p?.request ?? 0), reasoning = rate(p?.internal_reasoning ?? 0);
    if (![input, output, fee, reasoning].every(Number.isFinite)) continue;
    if (demo && /:online$/i.test(model.id)) continue; // searches the web on its own, at a price that is not in the list
    if (demo) {
      // Text only. Do not accept an unpriced surcharge or a missing quoted rate.
      const known = ['prompt','completion','request','internal_reasoning']; // any other charge (web search, images, audio) must be zero
      if (p.request === null || p.internal_reasoning === null ||
          Object.entries(p).some(([field,value]) => !known.includes(field) && rate(value) !== 0 &&
            !(field === 'input_cache_read' && rate(value) <= input))) continue;
    }
    const limit = Number(model.top_provider?.max_completion_tokens ?? model.max_completion_tokens ?? model.context_length);
    const label = typeof model.name === 'string' && model.name.trim();
    prices.set(model.id, { input, output, fee, reasoning, label:label && hide(label),
      limit: Number.isSafeInteger(limit) && limit > 0 ? limit : undefined });
  }
  if (!prices.size) fail('No models with usable prices were found. Check OpenRouter later.');
  return prices;
}

function consume(event, reply) {
  if (event === '[DONE]') return true;
  if (event.usage) reply.usage = { input: event.usage.prompt_tokens, output: event.usage.completion_tokens };
  if (!Array.isArray(event.choices) || event.choices.length > 1 || (!event.choices.length && !event.usage)) wrongShape();
  if (!event.choices.length) return;
  const choice = event.choices[0];
  if (!choice || typeof choice !== 'object') wrongShape();
  if (choice.delta?.refusal) refused();
  const content = choice.delta?.content;
  if (content != null) {
    if (typeof content !== 'string') wrongShape();
    reply.delta = content;
  }
  if (choice.finish_reason != null) reply.stop = choice.finish_reason;
}

// Round once, after summing the decimal prices, including sub-billionth rates.
function ceiling(rates, input, output) {
  const terms = [rates.input, rates.output, rates.reasoning, rates.fee].map((rate, i) => {
    const [digits, exponent] = rate.toExponential().split('e');
    const integer = digits.replace('.', '');
    return { value: BigInt(integer) * BigInt([input, output, output, 1][i]), power: Number(exponent) + 10 - integer.length };
  });
  const scale = Math.min(0, ...terms.map(t => t.power));
  const divisor = 10n ** BigInt(-scale);
  const sum = terms.reduce((n, t) => n + t.value * 10n ** BigInt(t.power - scale), 0n);
  return Number((sum + divisor - 1n) / divisor) / 1e9;
}

export function createOpenRouter(options = {}) {
  const request = transport('https://openrouter.ai/api/v1', options);
  const models = [], quotes = new WeakMap();
  let prices = new Map(), expires = 0, loading;
  async function refresh(key, force = false, signal) {
    if (!key) fail('Save an OpenRouter key first.');
    if (!force && Date.now() < expires) return models;
    if (!loading) {
      loading = withKey({ key }, () => request('/models', { authorization: 'Bearer ' + key }, null, signal, response => readPrices(response, options.demo))).then(list => {
        prices = list;
        models.splice(0, models.length, ...(options.models ?? list.keys()));
        expires = Date.now() + 86400000;
        return models;
      }).finally(() => { loading = null; });
    }
    return loading;
  }
  function estimate(job, usual = false) {
    const model = job.model ?? models[0];
    const rates = prices.get(model);
    if (!rates || Date.now() >= expires) fail('Choose a model with a current OpenRouter price.');
    const maximum = outputBudget(job, false, rates.limit);
    quotes.set(job, { model, rates, maximum });
    if (options.demo) return ceiling(rates, estimateInput(job), usual ? outputBudget(job, true, rates.limit) : maximum);
    return rates.fee + estimateInput(job) * rates.input + outputBudget(job, usual, rates.limit) * (rates.output + rates.reasoning);
  }
  const run = (job, context) => withKey(context, () => {
    if (!quotes.has(job)) estimate(job);
    const { model, rates, maximum } = quotes.get(job);
    if (prices.get(model) !== rates || Date.now() >= expires) fail('The prices changed. Check the estimate again.');
    const price = (i, o) => options.demo || rates.reasoning ? undefined : rates.fee + i * rates.input + o * rates.output;
    const headers = { authorization: 'Bearer ' + context.key, 'content-type': 'application/json' };
    const body = {
      model, max_tokens: maximum, stream: true, stream_options: { include_usage: true },
      // The model list gives starting prices. Keep routing within the quote.
      provider: { allow_fallbacks: false, ...(options.demo && { require_parameters: true }), max_price: {
        prompt: rates.input * 1000000, completion: rates.output * 1000000, request: rates.fee,
      } },
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt(job) }],
    };
    return request('/chat/completions', headers, body, context.signal, (response, activity) => stream(response, job, context, consume, price, activity,
      options.demo && { output: rates.output, free: !(rates.input || rates.output || rates.reasoning || rates.fee) }), context.onBill);
  });
  if (options.demo) {
    models.push(...options.models);
    // Use the same reservation as a one-version request with the shortest
    // possible text part. A larger card can cost more without exhausting credit.
    function catalog() {
      const available = models.filter(model => prices.has(model));
      const names = Object.fromEntries(available.map(model => [model, prices.get(model).label || model]));
      const minimum = Math.min(...available.map(model => estimate({
        model, type:'branch', count:1, instructions:'', versionIds:['v'], notes:[],
        files:[{versionId:'v', itemId:'i', part:'a', name:'.js', text:''}],
      })));
      return { names, minimum:available.length ? minimum : 0 };
    }
    return { id, name, models, run, catalog, async offers() {
      await refresh(options.key, false, AbortSignal.timeout(5000));
      return catalog();
    }, async estimate(job, usual, signal) {
      if (!quotes.has(job)) await refresh(options.key, true, signal);
      return estimate(job, usual);
    } };
  }
  return { id, name, models, estimate, run, refresh };
}

export const { models, estimate, run, refresh } = createOpenRouter();
