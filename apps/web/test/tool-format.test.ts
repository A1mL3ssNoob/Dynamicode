import { describe, expect, it } from 'vitest';
import { formatToolDisplay } from '../src/utils/toolFormat';

describe('tool rows', () => {
  it('keeps Windows paths as they are', () => {
    const path = 'C:\\work\\tasks\\new\\repo.ts';
    expect(formatToolDisplay('Read', path).arg).toBe(path);
    expect(formatToolDisplay('Read', JSON.stringify({ path })).arg).toBe(path);
  });

  it('still opens escaped text and JSON', () => {
    expect(formatToolDisplay('Run', 'echo \\"hi\\"\\nls').fullArg).toBe('echo "hi"\nls');
    expect(formatToolDisplay('Run', '{\\"command\\":\\"ls\\"}').arg).toBe('ls');
    expect(formatToolDisplay('Run', '{"command":"ls -la"}').arg).toBe('ls -la');
  });
});
