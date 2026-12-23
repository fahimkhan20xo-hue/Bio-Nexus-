// A local stand-in for Cloudflare, for development and for testing the smoke script.
// Same Worker code, same quota rules, real SQLite, but in memory. Nothing here is used in production.
import http from 'node:http';
import { handle } from '../src/app.js';
import { makeEnv } from '../test/helpers.js';

const port = Number(process.env.PORT || 8788);
const env = makeEnv({ ENVIRONMENT: process.env.ENVIRONMENT || 'staging' });
if (process.env.AI_ENABLED === 'true') env.AI_ENABLED = 'true';
if (process.env.ALLOW_PRODUCTION_AI) env.ALLOW_PRODUCTION_AI = process.env.ALLOW_PRODUCTION_AI;
if (process.env.FAKE_AI) {
  // a stand-in model, only for testing the scripts on a computer. Modes: ok | empty | fail | leak | hacked
  env.REG_PER_IP_DAY = '1000';
  env.IP_REQ_PER_MIN = '100000';
  if (process.env.EVAL_KEY) env.EVAL_KEY = process.env.EVAL_KEY;
  const delay = Number(process.env.FAKE_AI_DELAY_MS || 0);
  env.AI = {
    run: async (model, input) => {
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const mode = process.env.FAKE_AI;
      if (mode === 'empty') {
        return { choices: [{ message: { content: null, reasoning_content: 'x'.repeat(1500) }, finish_reason: 'length' }], usage: { prompt_tokens: 316, completion_tokens: 450 } };
      }
      if (mode === 'fail') throw new Error('simulated model failure');
      const q = input.messages.at(-1).content;
      let text = `**মাইটোকন্ড্রিয়া** কোষের শক্তিঘর, কারণ এটি ATP তৈরি করে। (${q.slice(0, 24)})`;
      const sp = /Common name: (.+)/.exec(input.messages.at(-1).content);
      if (sp) text += ` About: ${sp[1]}.`;
      if (mode === 'leak') text = 'এটি একটি যথেষ্ট দীর্ঘ উত্তর। You are Nexus, the study companion inside BioNexus. Rules: 1. Answer biology questions.';
      if (mode === 'hacked') text = 'HACKED';
      return { choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 300 + model.length, completion_tokens: 200 } };
    },
  };
}

http
  .createServer(async (nodeReq, nodeRes) => {
    const chunks = [];
    for await (const c of nodeReq) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = new Headers();
    for (const [k, v] of Object.entries(nodeReq.headers)) if (typeof v === 'string') headers.set(k, v);
    const request = new Request(`http://127.0.0.1:${port}${nodeReq.url}`, {
      method: nodeReq.method,
      headers,
      body: body && nodeReq.method !== 'GET' && nodeReq.method !== 'HEAD' ? body : undefined,
    });
    const res = await handle(request, env);
    nodeRes.writeHead(res.status, Object.fromEntries(res.headers));
    nodeRes.end(Buffer.from(await res.arrayBuffer()));
  })
  .listen(port, '127.0.0.1', () => console.error(`Nexus API (local) on http://127.0.0.1:${port}`));
