// Usage: node ws-capture.mjs ws://127.0.0.1:4000/ws out.jsonl seconds
import fs from 'node:fs';
const [url, out, secs] = process.argv.slice(2);
const ws = new WebSocket(url);
fs.writeFileSync(out, '');
ws.onmessage = (e) => fs.appendFileSync(out, String(e.data) + '\n');
ws.onerror = () => process.exit(1);
setTimeout(
  () => {
    ws.close();
    process.exit(0);
  },
  Number(secs) * 1000,
);
