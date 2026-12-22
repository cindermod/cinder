// Certificates for the pretend Discord, made in memory for one run: a CA and a server certificate per
// name. Node can sign but not write X.509, so the few DER pieces are put together here.
import crypto from "node:crypto";

const tlv = (tag, ...parts) => {
    const body = Buffer.concat(parts);
    if (body.length < 128) return Buffer.concat([Buffer.from([tag, body.length]), body]);
    const len = Buffer.from(body.length.toString(16).padStart(body.length > 0xffff ? 6 : body.length > 0xff ? 4 : 2, "0"), "hex");
    return Buffer.concat([Buffer.from([tag, 0x80 | len.length]), len, body]);
};
const seq = (...p) => tlv(0x30, ...p);
const octets = (...p) => tlv(0x04, ...p);
const TRUE = Buffer.from([1, 1, 0xff]);
function oid(dotted) {
    const [a, b, ...rest] = dotted.split(".").map(Number);
    const out = [a * 40 + b];
    for (const n of rest) {
        const part = [n & 127];
        for (let v = n >> 7; v; v >>= 7) part.unshift((v & 127) | 128);
        out.push(...part);
    }
    return tlv(0x06, Buffer.from(out));
}
const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));
const name = cn => seq(tlv(0x31, seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(cn)))));
const time = d => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z"));
const extension = (id, critical, value) => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));
const pem = der => `-----BEGIN CERTIFICATE-----\n${der.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`;

function certificate({ subject, issuer, key, signer, extensions }) {
    const now = Date.now(), hour = 3600e3;
    const serial = crypto.randomBytes(12);
    serial[0] = 0x40 | (serial[0] & 0x3f);   // positive, no leading zero
    const tbs = seq(
        tlv(0xa0, Buffer.from([2, 1, 2])), tlv(0x02, serial), ECDSA_SHA256, name(issuer),
        seq(time(new Date(now - 24 * hour)), time(new Date(now + 24 * hour))),   // of no use after a day
        name(subject), key.publicKey.export({ type: "spki", format: "der" }), tlv(0xa3, seq(...extensions)));
    return pem(seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.from([0]), crypto.sign("sha256", tbs, signer.privateKey))));
}

const newKey = () => crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });

// { ca: the CA certificate as PEM, forHost(host): { key, cert } }. The CA's key never leaves this object.
export function makeAuthority(subject = "Cinder replay, made up, one day") {
    const caKey = newKey(), key = newKey();   // one key for all server certificates is enough
    const ca = certificate({ subject, issuer: subject, key: caKey, signer: caKey, extensions: [
        extension("2.5.29.19", true, seq(TRUE)),                         // basicConstraints: a CA
        extension("2.5.29.15", true, Buffer.from([3, 2, 1, 6])),         // keyUsage: sign certificates and CRLs
    ] });
    const made = new Map();
    return {
        ca,
        forHost(host) {
            if (!made.has(host)) made.set(host, {
                key: key.privateKey.export({ type: "pkcs8", format: "pem" }),
                cert: certificate({ subject: host.slice(0, 64), issuer: subject, key, signer: caKey, extensions: [
                    extension("2.5.29.15", true, Buffer.from([3, 2, 7, 0x80])),   // digitalSignature
                    extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))),   // serverAuth
                    extension("2.5.29.17", false, seq(tlv(0x82, Buffer.from(host)))),
                ] }),
            });
            return made.get(host);
        },
    };
}
