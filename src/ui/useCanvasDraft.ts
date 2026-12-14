import { useEffect, useRef, useState } from 'react';
import { parseSharePayload, type SharePayload } from '../engine/shareCodec';

const key = 'netlab-ai.canvas.v1';

const freeKey = 'netlab-ai.free.v1';
export function readDraft(slot = key) {
  try {
    return parseSharePayload(localStorage.getItem(slot) ?? '');
  } catch {
    return null;
  }
}

// Keep edit history inside one scenario. Only the current draft survives a reload.
export function useCanvasDraft(data: SharePayload, enabled: boolean) {
  const [draft, setDraft] = useState(() => readDraft());
  const [freeDraft, setFreeDraft] = useState(() => readDraft(freeKey));
  const [warning, setWarning] = useState(false);
  const history = useRef<SharePayload[]>([]);
  const [index, setIndex] = useState(-1);
  const current = useRef(-1);
  const { topology, name, srcDeviceId, dstIp } = data;
  function clear() {
    history.current = [];
    current.current = -1;
    setIndex(-1);
  }
  useEffect(() => {
    if (!enabled) { clear(); return; }
    const item: SharePayload = { v: 1, topology, name, srcDeviceId, dstIp };
    const stack = history.current;
    const prev = stack[current.current];
    if (prev?.topology === topology) {
      stack[current.current] = item;
    } else {
      stack.splice(current.current + 1);
      stack.push(item);
      if (stack.length > 40) stack.shift();
      current.current = stack.length - 1;
      setIndex(current.current);
    }
    if (!topology.devices.length) return;
    const text = JSON.stringify(item);
    if (!parseSharePayload(text)) return;
    setDraft(item);
    if (name === 'custom') setFreeDraft(item);
    try {
      localStorage.setItem(key, text);
      if (name === 'custom') localStorage.setItem(freeKey, text);
      setWarning(false);
    } catch {
      setWarning(true);
    }
  }, [topology, name, srcDeviceId, dstIp, enabled]);

  function step(delta: 1 | -1) {
    const i = current.current + delta;
    const item = history.current[i];
    if (item) {
      current.current = i;
      setIndex(i);
    }
    return item;
  }
  return { draft, freeDraft, warning, clear, step, canUndo: index > 0, canRedo: index >= 0 && index < history.current.length - 1 };
}
