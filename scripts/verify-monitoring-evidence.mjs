#!/usr/bin/env node
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const filePath = process.argv[2] ?? 'logs/monitoring-evidence.jsonl';
const hmacSecret = process.env.INFRA_EVIDENCE_HMAC_SECRET;
const requireHmac = process.argv.includes('--require-hmac');
let sequence = 0;
let previousHash = '0'.repeat(64);
let signedRecords = 0;

try {
    const input = createInterface({ input: createReadStream(filePath), crlfDelay: Infinity });
    for await (const line of input) {
        if (!line.trim()) continue;
        const entry = JSON.parse(line);
        const { hash, signature, ...unsigned } = entry;
        const calculatedHash = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');

        if (entry.schemaVersion !== 1 || entry.sequence !== sequence + 1
            || entry.previousHash !== previousHash || hash !== calculatedHash) {
            throw new Error(`Hash-chain verification failed at record ${sequence + 1}`);
        }

        if (signature) {
            if (!hmacSecret) throw new Error('INFRA_EVIDENCE_HMAC_SECRET is required to verify signed records');
            const expected = Buffer.from(createHmac('sha256', hmacSecret).update(hash).digest('hex'), 'hex');
            const actual = Buffer.from(signature, 'hex');
            if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
                throw new Error(`HMAC verification failed at record ${sequence + 1}`);
            }
            signedRecords += 1;
        } else if (requireHmac) {
            throw new Error(`Record ${sequence + 1} is not HMAC-signed`);
        }

        sequence = entry.sequence;
        previousHash = hash;
    }

    if (sequence === 0) throw new Error('Evidence file is empty');
    console.log(JSON.stringify({
        valid: true,
        records: sequence,
        hmacSignedRecords: signedRecords,
        integrity: signedRecords === sequence ? 'sha256-chain+hmac-sha256' : 'sha256-chain',
        finalHash: previousHash,
        file: filePath,
    }, null, 2));
} catch (error) {
    console.error(`Evidence verification failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    process.exitCode = 1;
}
