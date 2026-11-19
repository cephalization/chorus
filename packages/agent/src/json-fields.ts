/**
 * Incremental reader for the top-level string fields of a JSON object that arrives in
 * fragments (a model streaming a tool call's arguments). Text is reported as it arrives, so
 * the first sentence of `{"text": "…"}` can be spoken while the rest is still being generated.
 */
export const stringFields = (handlers: {
  /** Decoded characters of a top-level string value, in order. */
  readonly onChunk: (field: string, chunk: string) => void;
  /** The field's closing quote was seen. */
  readonly onEnd?: (field: string) => void;
}) => {
  let depth = 0;
  let mode: 'structure' | 'key' | 'value' | 'nested' = 'structure';
  let expectKey = false;
  let afterColon = false;
  let key = '';
  let escaped = false;
  let unicode: string | undefined;

  const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };

  return (fragment: string) => {
    let chunk = '';
    const emit = (ch: string) => {
      if (mode === 'key') key += ch;
      else if (mode === 'value') chunk += ch;
    };
    for (const ch of fragment) {
      if (mode === 'structure') {
        if (ch === '{' || ch === '[') {
          depth++;
          if (depth === 1) expectKey = ch === '{';
        } else if (ch === '}' || ch === ']') depth--;
        else if (ch === ':' && depth === 1) afterColon = true;
        else if (ch === ',' && depth === 1) {
          expectKey = true;
          afterColon = false;
        } else if (ch === '"') {
          if (depth === 1 && expectKey && !afterColon) {
            mode = 'key';
            key = '';
          } else mode = depth === 1 && afterColon ? 'value' : 'nested';
        }
        continue;
      }
      if (unicode !== undefined) {
        unicode += ch;
        if (unicode.length === 4) {
          emit(String.fromCharCode(Number.parseInt(unicode, 16)));
          unicode = undefined;
        }
      } else if (escaped) {
        escaped = false;
        if (ch === 'u') unicode = '';
        else emit(ESCAPES[ch] ?? ch);
      } else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        if (mode === 'key') expectKey = false;
        if (mode === 'value') {
          if (chunk) handlers.onChunk(key, chunk);
          chunk = '';
          handlers.onEnd?.(key);
          afterColon = false;
        }
        mode = 'structure';
      } else emit(ch);
    }
    if (mode === 'value' && chunk) handlers.onChunk(key, chunk);
  };
};
