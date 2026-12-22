// Condenses an exported usage trace into the list of things worth fixing.
// Usage: node tools/trace-report.mjs <dynamicode-trace-*.jsonl.gz | *.jsonl> [--full HH:MM[:SS] | --agents]
//   --full    every entry within one minute of that local time
//   --agents  every system prompt, then every agent turn in full, for judging the prompts
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';

const [file, flag, at] = process.argv.slice(2);
if (!file) {
  console.error('Usage: node tools/trace-report.mjs <trace file> [--full HH:MM[:SS] | --agents]');
  process.exit(1);
}
const raw = fs.readFileSync(file);
const text = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString('utf8');
let broken = 0;
const entries = text.split('\n').filter(Boolean).flatMap((line) => {
  try {
    return [JSON.parse(line)];
  } catch {
    broken += 1;
    return [];
  }
});
const context = entries.find((e) => e.kind === 'export');
const log = entries.filter((e) => e !== context).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
const ms = (e) => Date.parse(e.t);
const p2 = (n) => String(n).padStart(2, '0');
const when = (e) => {
  const d = new Date(e.t);
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};
const brief = (v, n = 220) => (typeof v === 'string' ? v : (JSON.stringify(v) ?? '')).replace(/\s+/g, ' ').slice(0, n);

if (flag === '--full') {
  for (const e of log.filter((x) => {
    const target = new Date(x.t);
    const [h, m, s = 0] = (at ?? '').split(':').map(Number);
    target.setHours(h, m, s, 0);
    return Math.abs(ms(x) - target.getTime()) <= 60_000;
  })) {
    const { t: _t, src, kind, ...rest } = e;
    console.log(when(e), src, kind, brief(rest, 600));
  }
  process.exit(0);
}

if (flag === '--agents') {
  const prompts = new Map(log.filter((e) => e.kind === 'agent.system').map((e) => [e.system, e]));
  for (const [id, e] of prompts) console.log(`\n# System prompt ${id} (first used ${when(e)}, ${e.text.length} chars)\n\n${e.text}`);
  const ends = new Map(log.filter((e) => e.kind === 'agent.end').map((e) => [e.turn, e]));
  for (const e of log.filter((x) => x.kind === 'agent.start')) {
    const end = ends.get(e.turn);
    console.log(`\n# ${when(e)} ${e.sessionId} ${e.model} ${e.effort ?? ''} system=${e.system ?? 'none'}${end?.newProviderSession ? ' (new provider session)' : ''}`);
    console.log(`\n## Sent\n${e.prompt}${e.attachments ? `\n[attachments: ${e.attachments.join(', ')}]` : ''}`);
    if (!end) {
      console.log('\n## Never finished');
      continue;
    }
    console.log(`\n## Did (${(end.ms / 1000).toFixed(1)}s, ${end.ok ? 'ok' : `failed: ${end.error}`}, usage ${brief(end.usage ?? 'unknown')})`);
    for (const s of end.steps) {
      const at = `+${(s.ms / 1000).toFixed(1)}s`;
      if (s.think !== undefined) console.log(`${at} [thinks] ${s.think}`);
      else if (s.say !== undefined) console.log(`${at} [says] ${s.say}`);
      else if (s.tool !== undefined) console.log(`${at} [tool${s.ok === false ? ' FAILED' : ''}] ${s.tool} ${s.arg}${s.out ? `\n    ${s.out.replace(/\n/g, '\n    ')}` : ''}`);
      else console.log(`${at} ${brief({ ...s, ms: undefined }, 2000)}`);
    }
  }
  process.exit(0);
}

/** Groups repeats, most frequent first, with the first time each one was seen. */
function section(title, items, key) {
  if (items.length === 0) return;
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    const g = groups.get(k) ?? { count: 0, first: item };
    g.count += 1;
    groups.set(k, g);
  }
  console.log(`\n## ${title} (${items.length})`);
  for (const [k, g] of [...groups].sort((a, b) => b[1].count - a[1].count).slice(0, 40)) {
    console.log(`- ${g.count}x ${k}  [${when(g.first)}]`);
  }
}
const of = (...kinds) => log.filter((e) => kinds.includes(e.kind));

const { settings: _settings, models: _models, ...about } = context ?? {};
console.log(`# ${log.length} entries, ${log.length ? `${when(log[0])} to ${when(log.at(-1))}` : 'empty'}${broken ? `, ${broken} unreadable lines` : ''}`);
if (context) console.log(brief(about, 500));

// A start with no stop before it means the previous run was killed or crashed.
const lifecycle = of('start', 'stop', 'trace.off');
section('Ended without a clean stop', lifecycle.filter((e, i) => e.kind === 'start' && lifecycle[i - 1]?.kind === 'start'), (e) => `next start v${e.version}`);
section('Trace stopped for the day, file full', of('full'), () => 'limit reached');
section('Crashes', of('crash'), (e) => brief(e.error));
section('UI errors', of('error'), (e) => `${brief(e.message)} ${brief(e.stack ?? e.at, 160)}`);
section('Logged errors and warnings', of('log.error', 'log.warn'), (e) => `${e.src} ${e.kind.slice(4)}: ${brief(e.args)}`);
section('Failed commands', of('command').filter((e) => !e.ok), (e) => `${e.type}: ${brief(e.error)}`);
section('Slow commands (>1s)', of('command').filter((e) => e.ms > 1000), (e) => `${e.type} about ${Math.round(e.ms / 1000)}s`);
section('Failed or slow requests', of('http'), (e) => `${e.method} ${e.path} ${e.status}${e.ms > 1000 ? ` about ${Math.round(e.ms / 1000)}s` : ''}`);
section('Clicks that did nothing', of('deadclick'), (e) => e.on);
section('Repeated clicking', of('rageclick'), (e) => e.on);
section('Text overflow', of('overflow').flatMap((e) => e.items.map((item) => ({ ...e, item }))), (e) => `${e.item} on ${e.route}`);
section('Freezes and slow input', of('freeze', 'slow-input'), (e) => `${e.kind} ${e.on ?? e.name} up to ${Math.ceil(e.ms / 100) * 100}ms`);
section('Connection lost', of('connection').filter((e) => /reconnecting|offline/.test(e.state)), (e) => e.state);

const turns = [];
const open = new Map();
for (const e of of('turn')) {
  if (e.phase === 'queued' || !open.has(e.sessionId)) {
    if (e.phase !== 'queued' && !['connecting', 'waiting_model'].includes(e.phase)) continue;
    open.set(e.sessionId, { start: e, first: null });
  }
  const turn = open.get(e.sessionId);
  if (!turn.first && ['thinking', 'tool_calling', 'streaming'].includes(e.phase)) turn.first = e;
  if (['completed', 'failed', 'aborted'].includes(e.phase)) {
    turns.push({ ...turn, end: e });
    open.delete(e.sessionId);
  }
}
if (turns.length > 0) {
  const waits = turns.filter((t) => t.first).map((t) => (ms(t.first) - ms(t.start)) / 1000).sort((a, b) => a - b);
  const pick = (q) => waits[Math.min(waits.length - 1, Math.floor(waits.length * q))]?.toFixed(1) ?? '-';
  console.log(`\n## Turns (${turns.length}): wait for first output, median ${pick(0.5)}s, p90 ${pick(0.9)}s, max ${pick(1)}s`);
  for (const t of turns) {
    const wait = t.first ? (ms(t.first) - ms(t.start)) / 1000 : null;
    if (t.end.phase === 'completed' && (wait ?? 0) < 10) continue;
    console.log(`- ${when(t.start)} ${t.end.sessionId} ${t.end.model ?? ''} ${t.end.phase}, wait ${wait?.toFixed(1) ?? 'no output'}s, total ${((ms(t.end) - ms(t.start)) / 1000).toFixed(1)}s ${brief(t.end.error)}`);
  }
}
for (const t of open.values()) console.log(`- never finished: ${when(t.start)} ${t.start.sessionId}`);

// Settings that differ at a start from what they were last set to
const starts = of('start').filter((e) => e.settings);
const changes = [];
starts.slice(1).forEach((e, i) => {
  for (const key of Object.keys({ ...starts[i].settings, ...e.settings })) {
    const [before, after] = [starts[i].settings[key], e.settings[key]].map((v) => JSON.stringify(v));
    if (before === after) continue;
    const byUser = of('command').some(
      (c) => c.t > starts[i].t && c.t < e.t && c.ok && /setting|visibility|agent/.test(c.type) && JSON.stringify(c.payload).includes(key.replace(/^preferredModels$/, 'Model')),
    );
    if (!byUser) changes.push({ ...e, text: `${key}: ${brief(before, 80)} -> ${brief(after, 80)} (v${starts[i].version} -> v${e.version})` });
  }
});
section('Settings changed without the user', changes, (e) => e.text);

section('Messages shown to the user', of('toast'), (e) => brief(e.text, 120));
section('Where time was spent (page opens)', of('route'), (e) => e.to);
