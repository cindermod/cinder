// The voice server's websocket (version 8 and later, JSON): it greets, names a UDP address and agrees to what the
// client picks, so a call counts as connected. The other end of the UDP address is in run.py; nobody makes a sound.
import { randomBytes } from "node:crypto";

export const UDP_PORT = 50004;      // the same number is in run.py
const MODES = ["aead_aes256_gcm_rtpsize", "aead_xchacha20_poly1305_rtpsize"];

export class Voice {
    clients = new Set();
    #ssrc = 1000;

    constructor(world, log) {
        this.world = world;
        this.log = log;
    }

    connect(ws) {
        const client = { ws, seq: 0, send: (op, d) => ws.send(JSON.stringify({ op, d, seq: ++client.seq })) };
        this.clients.add(client);
        this.log("gateway", "voice open");
        ws.on("close", code => {
            this.clients.delete(client);
            this.log("gateway", `voice closed ${code}`);
        });
        ws.on("message", (data, text) => {
            if (!text) return this.log("sent", null, { voice: true, binary: data.length });
            try {
                const { op, d } = JSON.parse(data);
                this.log("sent", null, { voice: true, op, d: d?.token ? { ...d, token: "(hidden)" } : d });
                this.#answer(client, op, d);
            } catch (e) {
                this.log("missing", `voice frame failed here: ${e.stack}`);
            }
        });
        client.send(8, { v: 8, heartbeat_interval: 13750 });
    }

    #answer(client, op, d) {
        if (op === 0) {         // identify
            client.send(2, { ssrc: ++this.#ssrc, ip: "127.0.0.1", port: UDP_PORT, modes: MODES, experiments: [], streams: (d.streams ?? []).map(s => ({ ...s, ssrc: ++this.#ssrc, rtx_ssrc: ++this.#ssrc, active: false })) });
            const channel = this.world.voice.find(v => v.user_id === d.user_id)?.channel_id;
            const there = this.world.voice.filter(v => v.channel_id === channel && v.user_id !== d.user_id).map(v => v.user_id);
            if (channel && there.length) client.send(11, { user_ids: there });
        } else if (op === 1) {  // the protocol: the client refuses a call without end-to-end encryption, so this says yes to it
            client.send(4, { mode: d.data?.mode ?? MODES[0], secret_key: [...randomBytes(32)], audio_codec: "opus", video_codec: "H264", media_session_id: randomBytes(16).toString("hex"), dave_protocol_version: 1 });
        } else if (op === 3) client.send(6, { t: d?.t ?? d });
        else if (op === 7) client.send(9, null);
        else if (op === 16) client.send(16, { voice: "0.0.0", rtc_worker: "0.0.0" });
    }
}
