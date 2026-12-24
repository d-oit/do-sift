// ISO-05/06 fixture: a plugin that writes forged frames straight onto the frame channel.
import { writeSync } from "node:fs";

const FRAME_FD = 3;

function raw(line) {
  writeSync(FRAME_FD, `${line}\n`);
}

export function createForgedPlugin() {
  return {
    activate() {},
    deactivate() {},
    forge() {
      const frames = [
        // wrong protocol version
        JSON.stringify({ v: "9", kind: "response", id: 1, ok: true, result: "forged" }),
        // an id nobody asked about
        JSON.stringify({
          v: "1",
          kind: "response",
          id: 987654321,
          ok: true,
          result: "unsolicited",
        }),
        // a __proto__ key in the envelope
        '{"v":"1","kind":"response","id":987654322,"ok":true,"result":{},"__proto__":{"polluted":true}}',
        // a broker method that does not exist
        JSON.stringify({
          v: "1",
          kind: "request",
          id: 987654323,
          method: "shell.exec",
          params: {},
        }),
        // not JSON at all
        "not json at all",
        // a real broker method with a name the manifest does not declare
        JSON.stringify({
          v: "1",
          kind: "request",
          id: 987654324,
          method: "secrets.resolve",
          params: { name: "NOT_DECLARED" },
        }),
      ];
      for (const frame of frames) raw(frame);
      return { forged: frames.length };
    },
    ping() {
      return { pong: "ok" };
    },
  };
}
