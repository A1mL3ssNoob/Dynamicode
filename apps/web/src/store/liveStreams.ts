import type { CliStreamChunk } from '@dynamic/protocol';
import type { LiveToolStep, StreamingChunkState } from '../types/view-context';

/**
 * What running turns are producing right now, per session. Text that is on screen has to stay there
 * until the snapshot holding its final form is shown, so ending a stream takes two steps: items that
 * arrive while it is live are held back, and the switch happens in one go when the turn is over.
 */
export type LiveStreams = Record<string, StreamingChunkState>;

const EMPTY: StreamingChunkState = { thinking: '', text: '', tools: [] };

export function mainSessionOf(channelId: string): string {
  return channelId === 'main' ? 'main' : `main-${channelId}`;
}

export function isMainSession(sessionId: string): boolean {
  return sessionId === 'main' || sessionId.startsWith('main-');
}

function without(streams: LiveStreams, sessionId: string): LiveStreams {
  if (!(sessionId in streams)) return streams;
  const next = { ...streams };
  delete next[sessionId];
  return next;
}

function toolLabel(tool?: LiveToolStep): string | undefined {
  return (tool && [tool.verb, tool.arg].filter(Boolean).join(' ')) || undefined;
}

export function addChunk(
  streams: LiveStreams,
  sessionId: string,
  chunk: CliStreamChunk,
): LiveStreams {
  const known = streams[sessionId];
  const cur = known && !known.settled ? known : EMPTY;
  const put = (patch: Partial<StreamingChunkState>): LiveStreams => ({
    ...streams,
    [sessionId]: { ...cur, ...patch },
  });
  switch (chunk.kind) {
    case 'thinking':
      return put({
        thinking:
          cur.thinking.length > 0 && chunk.text.startsWith(cur.thinking)
            ? chunk.text
            : cur.thinking + chunk.text,
      });
    case 'text':
      return put({ text: chunk.delta === false ? chunk.text : cur.text + chunk.text });
    case 'tool_start': {
      const step: LiveToolStep = {
        callId: chunk.callId,
        verb: chunk.verb,
        arg: chunk.arg,
        running: true,
      };
      const seen = cur.tools.some((t) => t.callId === step.callId);
      return put({
        activeTool: toolLabel(step),
        tools: seen
          ? cur.tools.map((t) => (t.callId === step.callId ? { ...t, ...step } : t))
          : [...cur.tools, step],
      });
    }
    case 'tool_output':
      if (!cur.tools.some((t) => t.callId === chunk.callId)) return streams;
      return put({
        tools: cur.tools.map((t) =>
          t.callId === chunk.callId ? { ...t, out: (t.out ?? '') + chunk.out } : t,
        ),
      });
    case 'tool_end': {
      if (!cur.tools.some((t) => t.callId === chunk.callId)) return streams;
      const tools = cur.tools.map((t) =>
        t.callId === chunk.callId
          ? { ...t, running: false, ok: chunk.ok, out: chunk.out ?? t.out }
          : t,
      );
      return put({ tools, activeTool: toolLabel([...tools].reverse().find((t) => t.running)) });
    }
    default:
      return streams;
  }
}

/** The final form of something still shown live arrived: keep it back until the switch. */
export function holdItem(streams: LiveStreams, sessionId: string, itemId: string): LiveStreams {
  const cur = streams[sessionId];
  if (!cur || cur.settled || cur.held?.includes(itemId)) return streams;
  return { ...streams, [sessionId]: { ...cur, held: [...(cur.held ?? []), itemId] } };
}

/**
 * The transcript now has everything. The main bot's stream lives on for the chat, whose message
 * comes a little later.
 */
export function settle(streams: LiveStreams, sessionId: string): LiveStreams {
  const cur = streams[sessionId];
  if (!cur) return streams;
  if (!isMainSession(sessionId)) return without(streams, sessionId);
  return cur.settled ? streams : { ...streams, [sessionId]: { ...cur, settled: true, held: [] } };
}

/** A message appeared in a channel: if it is the main bot's finished answer, the stream is done. */
export function dropAnswered(streams: LiveStreams, channelId: string): LiveStreams {
  const sessionId = mainSessionOf(channelId);
  return streams[sessionId]?.settled ? without(streams, sessionId) : streams;
}

export function drop(streams: LiveStreams, sessionId: string): LiveStreams {
  return without(streams, sessionId);
}

const TAGS = 'dispatch_thread|thread_message|task_result';

/** Text as the user may see it while it is being written: without tags meant for Dynamicode. */
export function visibleText(text: string): string {
  const open = text
    .replace(new RegExp(`<(${TAGS})>[\\s\\S]*?</\\1>`, 'gi'), '')
    .replace(new RegExp(`<(${TAGS})>[\\s\\S]*$`, 'i'), '');
  // A tag may be cut off in the middle of its name
  const tail = /<([a-z_]*)$/i.exec(open);
  const cut = tail && TAGS.split('|').some((t) => t.startsWith(tail[1].toLowerCase()));
  return (cut ? open.slice(0, tail.index) : open).trimEnd();
}
