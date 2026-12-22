import { describe, expect, it } from 'vitest';
import {
  addChunk,
  dropAnswered,
  holdItem,
  settle,
  visibleText,
  type LiveStreams,
} from '../src/store/liveStreams';

const say = (s: LiveStreams, id: string, text: string): LiveStreams =>
  addChunk(s, id, { kind: 'text', text });

describe('live streams', () => {
  it('keeps a chat answer on screen until its message is there', () => {
    let s = say({}, 'main', '你');
    s = say(s, 'main', '好');
    s = addChunk(s, 'main', { kind: 'done' });
    s = holdItem(s, 'main', 'tr-1');
    // Another thread reports in the same channel while the answer is still being written
    expect(dropAnswered(s, 'main')).toBe(s);
    s = settle(s, 'main');
    expect(s.main).toMatchObject({ text: '你好', settled: true });
    expect(dropAnswered(s, 'main')).toEqual({});
    // The next answer starts from nothing
    expect(say(s, 'main', '新').main).toMatchObject({ text: '新' });
    expect(say(s, 'main', '新').main.settled).toBeUndefined();
  });

  it('switches a session from live to recorded in one step', () => {
    let s = say({}, 'S-1', '写完了');
    s = holdItem(s, 'S-1', 'a');
    s = holdItem(s, 'S-1', 'b');
    expect(s['S-1'].held).toEqual(['a', 'b']);
    expect(settle(s, 'S-1')).toEqual({});
    expect(holdItem({}, 'S-1', 'a')).toEqual({});
  });

  it('follows tools', () => {
    let s = addChunk({}, 'S-1', { kind: 'tool_start', callId: '1', verb: 'Read', arg: 'a' });
    s = addChunk(s, 'S-1', { kind: 'tool_start', callId: '2', verb: 'Read', arg: 'b' });
    s = addChunk(s, 'S-1', { kind: 'tool_end', callId: '2', ok: true });
    expect(s['S-1'].activeTool).toBe('Read a');
    expect(s['S-1'].tools.map((t) => t.running)).toEqual([true, false]);
  });

  it('never shows tags, not even half written ones', () => {
    expect(visibleText('好的。\n<dispatch_thread>{"a":1}</dispatch_thread>')).toBe('好的。');
    expect(visibleText('好的。\n<thread_message>{"threadId"')).toBe('好的。');
    expect(visibleText('好的。\n<disp')).toBe('好的。');
    expect(visibleText('好的。<')).toBe('好的。');
    expect(visibleText('a < b')).toBe('a < b');
    expect(visibleText('用 <div')).toBe('用 <div');
  });
});
